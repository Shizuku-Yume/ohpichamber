import { afterAll, describe, expect, mock, test } from 'bun:test';
import type { UiBlockReplyDraft } from './answer';
import { Window } from 'happy-dom';
import React, { act } from 'react';

// A block reads the directory itself, so a block's text needs the sync
// runtime; these tests are about the block's structure, not where it lives.
mock.module('@/hooks/useEffectiveDirectory', () => ({ useEffectiveDirectory: () => '/repo' }));
mock.module('../MarkdownRenderer', () => ({ MarkdownContent: () => null }));

const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
const browser = new Window({ url: 'http://localhost/' });
browser.document.write('<!doctype html><html><head></head><body></body></html>');
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  localStorage: browser.localStorage, sessionStorage: browser.sessionStorage, HTMLElement: browser.HTMLElement,
  KeyboardEvent: browser.KeyboardEvent, Event: browser.Event, HTMLInputElement: browser.HTMLInputElement,
  Element: browser.Element, Node: browser.Node, Text: browser.Text, SVGElement: browser.SVGElement,
  customElements: browser.customElements, MutationObserver: browser.MutationObserver, DOMParser: browser.DOMParser, CustomEvent: browser.CustomEvent,
  ResizeObserver: browser.ResizeObserver, IntersectionObserver: browser.IntersectionObserver,
  requestAnimationFrame: browser.requestAnimationFrame, cancelAnimationFrame: browser.cancelAnimationFrame
});
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
const { createRoot } = await import('react-dom/client');
const { UiBlock } = await import('./UiBlock');
const { STRAY_QUOTE_ERROR } = await import('./strayQuote');
const { onTabStep } = await import('../lib/scroll/timelineScrollIntent');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemContext } = await import('@/contexts/theme-system-context');
const { getDefaultTheme } = await import('@/lib/theme/themes');
type Answer = Parameters<NonNullable<Extract<React.ComponentProps<typeof UiBlock>['host'], { kind: 'page' }>['submit']>>[0];
type ReplyAnswer = Parameters<NonNullable<Extract<React.ComponentProps<typeof UiBlock>['host'], { kind: 'reply' }>['submit']>>[0];

const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);
afterAll(async () => { await act(() => root.unmount()); browser.happyDOM.abort(); globalThis.fetch = realFetch; });

// SAFETY: UiBlock reads only `currentTheme` from the theme system.
const themeSystem = { currentTheme: getDefaultTheme(false) } as React.ContextType<typeof ThemeSystemContext>;
// A key per draw: a reused instance would keep the previous block's sent state.
let drawn = 0;
type BlockProps = React.ComponentProps<typeof UiBlock>;
const render = (source: string, blockHost: BlockProps['host'], { key = ++drawn, draft }: {
  key?: number; draft?: BlockProps['draft'];
} = {}) => {
  return act(() => root.render(
    <I18nProvider>
      <ThemeSystemContext.Provider value={themeSystem}>
        <UiBlock key={key} source={source} complete host={blockHost} draft={draft} />
      </ThemeSystemContext.Provider>
    </I18nProvider>,
  ));
};
// Without submit it draws as in a reply.
const draw = (source: string, submit?: (answer: Answer) => Promise<void>) => render(source, submit ? { kind: 'page', submit, answered: null } : undefined);
type ReplySubmit = NonNullable<Extract<React.ComponentProps<typeof UiBlock>['host'], { kind: 'reply' }>['submit']>;
const drawReply = (source: string, submit: ReplySubmit) => render(source, { kind: 'reply', submit, answered: null });
const buttons = () => [...host.querySelectorAll('button')].map((button) => button.textContent);
const option = (label: string) => [...host.querySelectorAll('span')].find((element) => element.textContent === label);
const send = () => [...host.querySelectorAll('button')].find((button) => button.textContent === 'Send');
const press = async (label: string) => {
  const button = [...host.querySelectorAll('button')].find((candidate) => candidate.textContent === label);
  if (!button) throw new Error(`Expected a ${label} button, got ${buttons().join(', ')}`);
  await act(async () => button.click());
};

test('a waiting form without buttons gets one that sends its fields', async () => {
  const answers: Answer[] = [];
  await draw('root = Stack([scope])\nscope = Choice("scope", ["API", "Links"], "Scope")', async (answer) => { answers.push(answer); });
  const send = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Send');
  if (!send) throw new Error(`Expected a Send button, got ${buttons().join(', ')}`);
  await act(async () => send.click());
  expect(answers).toHaveLength(1);
  expect(answers[0].data.button).toBe('Send');
});

describe('prefilled fields', () => {
  const source = [
    'root = Stack([scope, checks, why])',
    'scope = Choice("scope", ["API", "Links"], "Scope", false, "Links")',
    'checks = Choice("checks", ["Lint", "Types"], "Checks", true, ["Types", "Docs"])',
    'why = Input("why", "Why", "", true, "Flaky on CI")',
  ].join('\n');
  const selected = (label: string) => host.querySelector('button[aria-label="' + label + '"]')?.getAttribute('aria-pressed');

  test('sends untouched defaults and only the options that were offered', async () => {
    const answers: Answer[] = [];
    await draw(source, async (answer) => { answers.push(answer); });
    expect(selected('Links')).toBe('true');
    expect(host.querySelector('[aria-label="Types"]')?.getAttribute('aria-checked')).toBe('true');
    expect(host.querySelector('textarea')?.value).toBe('Flaky on CI');
    await press('Send');
    expect(answers[0].data.values).toEqual({ scope: 'Links', checks: ['Types'], why: 'Flaky on CI' });
  });

  test('clearing defaults survives a draft remount and omits them from the answer', async () => {
    const answers: ReplyAnswer[] = [];
    let saved: UiBlockReplyDraft | undefined;
    const draft = { load: () => saved, save: (value: UiBlockReplyDraft | null) => { saved = value ?? undefined; } };
    const submit: ReplySubmit = async (answer) => { answers.push(answer); };
    await render(source, { kind: 'reply', submit, answered: null }, { draft });
    await act(() => option('Links')?.click());
    await act(() => option('Types')?.click());
    const reason = host.querySelector('textarea');
    if (!reason) throw new Error('Missing input');
    await act(() => {
      Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, 'value')?.set?.call(reason, '');
      reason.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await render(source, { kind: 'reply', submit, answered: null }, { draft });
    expect(selected('Links')).toBe('false');
    expect(host.querySelector('textarea')?.value).toBe('');
    expect(send()?.disabled).toBe(true);
    await act(() => option('API')?.click());
    await press('Send');
    expect(answers[0].values).toEqual({ scope: 'API' });
  });

  test('recorded answers do not regain omitted prefills after a reload', async () => {
    await render(source, { kind: 'page', submit: null, answered: { button: 'Send', values: { scope: 'API' } } });
    expect(selected('API')).toBe('true');
    expect(selected('Links')).toBe('false');
    expect(host.querySelector('[aria-label="Types"]')?.getAttribute('aria-checked')).toBe('false');
    expect(host.querySelector('textarea')?.value).toBe('');
  });

  for (const key of [' ', 'Enter']) {
    test('a second keyboard press clears the option without submitting: ' + key, async () => {
      await drawReply('root = Stack([Choice("scope", ["Links"])])', async () => {});
      const control = host.querySelector<HTMLButtonElement>('[aria-label="Links"]');
      if (!control) throw new Error('Missing choice');
      control.focus();
      for (const expected of ['true', 'false']) {
        await act(() => { control.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
        expect(selected('Links')).toBe(expected);
        expect(document.activeElement).toBe(control);
      }
      expect(send()?.disabled).toBe(true);
    });
  }
});

test('a form with its own button gets no second one', async () => {
  await draw('root = Stack([scope, go])\nscope = Choice("scope", ["API"])\ngo = Button("Go")', async () => { });
  expect(buttons()).toContain('Go');
  expect(buttons()).not.toContain('Send');
});

describe('a form in a reply without buttons', () => {
  const drawReply = (source: string, submit: (answer: ReplyAnswer, text: string) => Promise<void>) => act(() => root.render(
    <I18nProvider>
      <ThemeSystemContext.Provider value={themeSystem}>
        <UiBlock key={source} source={source} complete host={{ kind: 'reply', submit, answered: null }} />
      </ThemeSystemContext.Provider>
    </I18nProvider>,
  ));
  const buttonNamed = (name: string) => [...host.querySelectorAll('button')].find((button) => button.textContent === name);
  const form = 'root = Stack([deploy])\ndeploy = Choice("deploy", ["Yes", "No"], "What should Deploy do?")';

  test('sends the chosen fields, and offers Send only once one is filled', async () => {
    const answers: { answer: ReplyAnswer; text: string }[] = [];
    await drawReply(form, async (answer, text) => { answers.push({ answer, text }); });
    expect(buttonNamed('Send')?.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLElement>('[aria-label="Yes"]')?.click());
    expect(buttonNamed('Send')?.disabled).toBe(false);
    await act(async () => buttonNamed('Send')?.click());
    expect(answers).toEqual([{
      answer: { picks: [], values: { deploy: 'Yes' }, skipped: [] },
      text: 'The user answered the UI block in your previous reply:\n- What should Deploy do? Yes',
    }]);
    expect(host.textContent).toContain('Sent');
  });

  test('a block that lost a part draws the rest and says what it lost', async () => {
    await drawReply('root = Stack([state, note])\nstate = Badge("Done")\nnote = Callout()', async () => { });
    expect(host.textContent).toContain('Done');
    expect(host.textContent).toContain('Part of this block could not be drawn.');
    expect(host.textContent).toContain('missing required field');
  });

  test('a fold with nothing inside draws nothing and says nothing', async () => {
    await drawReply('root = Stack([state, a, b])\nstate = Badge("Done")\na = Details("Method notes")\nb = Details("Sources", [])', async () => { });
    expect(host.textContent).toContain('Done');
    expect(host.textContent).not.toContain('Method notes');
    expect(host.textContent).not.toContain('Sources');
    expect(host.textContent).not.toContain('could not be drawn');
  });

  test('a block with no fields gets no button', async () => {
    await drawReply('root = Stack([state])\nstate = Badge("Done")', async () => { });
    expect(host.textContent).toContain('Done');
    expect(buttons()).not.toContain('Send');
  });
});

test('a block that cannot be drawn says why and folds its source', async () => {
  await draw('root = Stack([question])\nquestion = Choice("approach", ["A"])\nConfirm = Button("Go")', async () => { });
  expect(host.textContent).toContain('Defined but never used: Confirm');
  const source = host.querySelector('pre');
  expect(source?.hidden).toBe(true);
  const toggle = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Source');
  await act(async () => toggle?.click());
  expect(source?.hidden).toBe(false);
});

test('a quote hint is drawn in the interface language with a literal escape, and the agent gets it in English', async () => {
  const reported: string[][] = [];
  const { I18nContext } = await import('@/lib/i18n/react-context');
  const { useI18n } = await import('@/lib/i18n');
  const { SHARE_DOCUMENT_MESSAGES } = await import('@/share-document/messages.generated');
  const hint = SHARE_DOCUMENT_MESSAGES['zh-CN']['chat.uiBlock.strayQuote'];
  function Chinese({ children }: { children: React.ReactNode }) {
    const i18n = useI18n();
    return <I18nContext.Provider value={{ ...i18n, t: (key, params) => (key === 'chat.uiBlock.strayQuote' ? hint : i18n.t(key, params)) }}>{children}</I18nContext.Provider>;
  }
  const show = (key: string, source: string, blockHost: React.ComponentProps<typeof UiBlock>['host']) => act(() => root.render(
    <I18nProvider>
      <Chinese>
        <ThemeSystemContext.Provider value={themeSystem}>
          <UiBlock key={key} source={source} complete host={blockHost} onNotDrawn={(errors) => { reported.push(errors); }} />
        </ThemeSystemContext.Provider>
      </Chinese>
    </I18nProvider>,
  ));
  await show('page', 'root = Stack([a])\na = Text("ein „X". Das war so.")', { kind: 'page', submit: null, answered: null });
  expect(host.textContent).toContain(hint);
  expect(hint).toContain('\\"');
  expect(reported).toEqual([[STRAY_QUOTE_ERROR]]);
  await show('reply', 'root = Stack([Text("Press "Save" now"), Badge("draft", "info")])', { kind: 'reply', submit: null, answered: null });
  expect(host.textContent).toContain('draft');
  expect(host.textContent).toContain(hint);
  expect(host.textContent).not.toContain(STRAY_QUOTE_ERROR);
});

const tabbedForm = 'root = Stack([tabs])\ntabs = Tabs([Tab("Editor", [Choice("editor", ["Zed"])]), Tab("Why", [Input("why", "Why?")])])';

test('a waiting form that ends with tabs steps through them with Next and sends from the last tab', async () => {
  const answers: Answer[] = [];
  await draw(tabbedForm, async (answer) => { answers.push(answer); });
  expect(buttons()).toContain('Next');
  expect(buttons()).not.toContain('Send');
  await press('Next');
  expect(host.textContent).toContain('Why?');
  expect(buttons()).not.toContain('Next');
  // Next went away, so focus moved to the tab it opened.
  expect(document.activeElement?.classList.contains('oc-box')).toBe(true);
  await press('Send');
  expect(answers).toHaveLength(1);
});

test('Next keeps the fields of earlier tabs and asks for the new tab to come into view, and the first draw does not', async () => {
  const answers: Answer[] = [];
  const steps: HTMLElement[] = [];
  const stop = onTabStep(host, (tabs) => { steps.push(tabs); });
  await draw(tabbedForm, async (answer) => { answers.push(answer); });
  expect(steps).toHaveLength(0);
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Zed"]')?.click());
  await press('Next');
  stop();
  expect(steps).toHaveLength(1);
  expect(steps[0].contains(document.activeElement)).toBe(true);
  await press('Send');
  expect(answers[0].data.values).toEqual({ editor: 'Zed' });
});

test('the host\'s controls stay under the block on every tab', async () => {
  await act(() => root.render(
    <I18nProvider>
      <ThemeSystemContext.Provider value={themeSystem}>
        <UiBlock key={++drawn} source={tabbedForm} complete host={{ kind: 'page', submit: async () => { }, answered: null }} actions={() => <button type="button">Decline</button>} />
      </ThemeSystemContext.Provider>
    </I18nProvider>,
  ));
  const decline = () => [...host.querySelectorAll('button')].find((button) => button.textContent === 'Decline');
  const tile = () => host.querySelector('.oc-box');
  expect(decline()).toBeDefined();
  expect(tile()?.contains(decline() ?? null)).toBe(false);
  await press('Next');
  expect(tile()?.contains(decline() ?? null)).toBe(false);
  expect(buttons()).toContain('Send');
  expect(tile()?.textContent).toContain('Send');
});

test('a tab with buttons of its own takes Next on their line', async () => {
  await draw('root = Stack([tabs])\ntabs = Tabs([Tab("A", [Choice("a", ["x"]), Button("Send A", "primary", "a")]), Tab("B", [Input("b")])])', async () => { });
  const row = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Next')?.parentElement;
  expect([...row?.querySelectorAll('button') ?? []].map((button) => button.textContent)).toEqual(['Send A', 'Next']);
});

test('tabs in a reply, or on a page nobody answers, step only through their strip', async () => {
  await draw(tabbedForm);
  expect(buttons()).not.toContain('Next');
  await act(() => root.render(
    <I18nProvider>
      <ThemeSystemContext.Provider value={themeSystem}>
        <UiBlock key={++drawn} source={tabbedForm} complete host={{ kind: 'page', submit: null, answered: null }} />
      </ThemeSystemContext.Provider>
    </I18nProvider>,
  ));
  expect(buttons()).not.toContain('Next');
});

test("a reply's form without buttons gets one that sends its fields", async () => {
  const answers: Parameters<ReplySubmit>[] = [];
  await drawReply('root = Stack([scope])\nscope = Choice("scope", ["API", "Links"], "Scope")', async (...answer) => { answers.push(answer); });
  const pick = option('API');
  if (!pick) throw new Error(`Expected an option, got ${buttons().join(', ')}`);
  await act(async () => pick.click());
  const press = send();
  if (!press) throw new Error(`Expected a Send button, got ${buttons().join(', ')}`);
  await act(async () => press.click());
  expect(answers).toHaveLength(1);
  expect(answers[0][0].values).toEqual({ scope: 'API' });
  expect(answers[0][0].picks).toEqual([]);
  expect(host.textContent).toContain('Sent');
  expect(buttons()).not.toContain('Send');
});

test("a reply's form with its own button gets no second one", async () => {
  await drawReply('root = Stack([scope, go])\nscope = Choice("scope", ["API"])\ngo = Button("Go")', async () => { });
  expect(buttons()).toContain('Go');
  expect(buttons()).not.toContain('Send');
});

test("a reply's block without fields or buttons gets no Send", async () => {
  await drawReply('root = Stack([badge])\nbadge = Badge("status")', async () => { });
  expect(buttons()).not.toContain('Send');
});

test("a reply's field-only form offers Send once a field has a value", async () => {
  await drawReply('root = Stack([scope])\nscope = Choice("scope", ["API", "Links"])', async () => { });
  expect(send()?.disabled).toBe(true);
  const pick = option('API');
  if (!pick) throw new Error(`Expected an option, got ${buttons().join(', ')}`);
  await act(async () => pick.click());
  expect(send()?.disabled).toBe(false);
});

test("an answered reply's field-only form shows Sent and no Send", async () => {
  await render('root = Stack([scope])\nscope = Choice("scope", ["API"])', {
    kind: 'reply', submit: null, answered: { picks: [], values: { scope: 'API' }, skipped: [] },
  });
  expect(host.textContent).toContain('Sent');
  expect(buttons()).not.toContain('Send');
});

test("a reply's Send can be tried again after a failed send", async () => {
  const attempts: number[] = [];
  await drawReply('root = Stack([scope])\nscope = Choice("scope", ["API"])', async () => {
    attempts.push(attempts.length);
    if (attempts.length === 1) throw new Error('The server did not answer');
  });
  const pick = option('API');
  if (!pick) throw new Error(`Expected an option, got ${buttons().join(', ')}`);
  await act(async () => pick.click());
  const first = send();
  if (!first) throw new Error(`Expected a Send button, got ${buttons().join(', ')}`);
  await act(async () => first.click());
  expect(host.textContent).toContain('Not sent. Try again.');
  expect(send()?.disabled).toBe(false);
  const second = send();
  if (!second) throw new Error(`Expected a Send button to retry, got ${buttons().join(', ')}`);
  await act(async () => second.click());
  expect(attempts).toHaveLength(2);
  expect(host.textContent).toContain('Sent');
});

test("a reply's failed send stops asking to retry once its fields are empty", async () => {
  await drawReply('root = Stack([scope])\nscope = Choice("scope", ["API", "Links"], "Scope", true)', async () => {
    throw new Error('The server did not answer');
  });
  const pick = option('API');
  if (!pick) throw new Error(`Expected an option, got ${buttons().join(', ')}`);
  await act(async () => pick.click());
  const first = send();
  if (!first) throw new Error(`Expected a Send button, got ${buttons().join(', ')}`);
  await act(async () => first.click());
  expect(host.textContent).toContain('Not sent. Try again.');
  await act(async () => pick.click());
  expect(send()?.disabled).toBe(true);
  expect(host.textContent).not.toContain('Not sent. Try again.');
});

test("a reply's decision keeps its failure line after the choice is cleared, since a press retries", async () => {
  await drawReply('root = Stack([go])\ngo = Button("Go")', async () => {
    throw new Error('The server did not answer');
  });
  const go = () => [...host.querySelectorAll('button')].find((button) => button.textContent === 'Go');
  await act(async () => go()?.click());
  expect(host.textContent).toContain('Not sent. Try again.');
  await act(async () => go()?.click());
  expect(host.textContent).toContain('Not sent. Try again.');
});

describe('a Steps block', () => {
  const classOf = (element: Element | undefined) => element?.getAttribute('class') ?? '';
  // The title is the element carrying the weight, whatever wrapper holds it.
  const titleOf = (title: string) => [...host.querySelectorAll('div')]
    .find((element) => element.textContent === title && classOf(element).includes('font-medium'));
  const markOf = (index: number) => [...host.querySelectorAll('span')]
    .find((element) => element.textContent === String(index) && classOf(element).includes('rounded-full'));

  test('a static flow reads at normal contrast instead of looking pending', async () => {
    await drawReply('root = Stack([flow])\nflow = Steps([{title: "Sender"}, {title: "Router"}], "row")', async () => { });
    expect(host.textContent).toContain('Sender');
    const title = classOf(titleOf('Sender'));
    expect(title).not.toContain('text-muted-foreground');
    const mark = classOf(markOf(1));
    expect(mark).toContain('text-foreground');
    expect(mark).not.toContain('text-muted-foreground');
  });

  test('an explicit todo step still reads as not started', async () => {
    await drawReply('root = Stack([flow])\nflow = Steps([{title: "Sender", status: "done"}, {title: "Router", status: "todo"}], "row")', async () => { });
    expect(classOf(titleOf('Router'))).toContain('text-muted-foreground');
    expect(classOf(markOf(2))).toContain('text-muted-foreground');
  });
});

test('toggle keys edit a choice without submitting and Send delivers the last selection', async () => {
  const answers: ReplyAnswer[] = [];
  await drawReply('root = Stack([Choice("target", ["Desktop", "Mobile"])])', async (answer) => { answers.push(answer); });
  const [desktop, mobile] = host.querySelectorAll<HTMLButtonElement>('[role="group"] button[aria-pressed]');
  for (const [control, key] of [[desktop, ' '], [mobile, 'Enter']] as const) {
    control.focus();
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    await act(() => { control.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(control);
    expect(control.getAttribute('aria-pressed')).toBe('true');
  }
  expect(desktop.getAttribute('aria-pressed')).toBe('false');
  expect(answers).toHaveLength(0);
  await press('Send');
  expect(answers.map((answer) => answer.values)).toEqual([{ target: 'Mobile' }]);
});

test('a partial reply survives a card remount and a recorded answer overrides the draft', async () => {
  const source = [
    'root = Stack([platform, build])',
    'platform = Card("Platform", [Button("Desktop"), Button("Mobile")])',
    'build = Card("Build", [Button("Debug"), Button("Release")])',
  ].join('\n');
  const answers: ReplyAnswer[] = [];
  let saved: UiBlockReplyDraft | undefined;
  const draft = {
    load: () => saved,
    save: (value: UiBlockReplyDraft | null) => { saved = value ?? undefined; },
  };
  const submit: ReplySubmit = async (answer) => { answers.push(answer); };
  await render(source, { kind: 'reply', submit, answered: null }, { draft });
  await press('Mobile');
  expect(answers).toHaveLength(0);
  await render(source, { kind: 'reply', submit, answered: null }, { draft });
  expect(buttons()).toContain('Change');
  expect(buttons()).not.toContain('Desktop');
  await press('Release');
  expect(answers).toEqual([{
    picks: [{ value: 'Platform', button: 'Mobile' }, { value: 'Build', button: 'Release' }],
    values: {}, skipped: [],
  }]);
  await render(source, { kind: 'reply', submit: null, answered: answers[0] }, { draft });
  expect(buttons()).not.toContain('Change');
  expect(buttons()).not.toContain('Debug');
  expect(host.textContent).toContain('Sent');
  expect(saved).toBeUndefined();
});

test('a waiting page claims its first press synchronously and blocks repeat sends', async () => {
  const pending = Promise.withResolvers<void>();
  const answers: Answer[] = [];
  await draw('root = Stack([Button("Approve"), Button("Reject")])', (answer) => {
    answers.push(answer);
    return pending.promise;
  });
  const [approve, reject] = host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
  await act(() => { approve.click(); reject.click(); });
  expect(answers.map((answer) => answer.data.button)).toEqual(['Approve']);
  expect(approve.getAttribute('aria-pressed')).toBe('true');
  expect(reject.getAttribute('aria-pressed')).toBe('false');
  await act(async () => pending.resolve());
  await press('Reject');
  expect(answers).toHaveLength(1);
});

test('a synchronized answer wins over a late rejection without offering a retry', async () => {
  const key = ++drawn;
  const pending = Promise.withResolvers<void>();
  const source = 'root = Stack([Choice("target", ["Desktop", "Mobile"])])';
  await render(source, { kind: 'reply', submit: () => pending.promise, answered: null }, { key });
  await act(() => option('Desktop')?.click());
  await press('Send');
  expect(send()?.disabled).toBe(true);
  await render(source, {
    kind: 'reply', submit: null, answered: { values: { target: 'Mobile' }, picks: [], skipped: [] },
  }, { key });
  await act(async () => pending.reject(new Error('Already answered elsewhere')));
  expect(host.querySelector('[role="group"] button[aria-pressed="true"]')?.getAttribute('aria-label')).toBe('Mobile');
  expect(host.textContent).toContain('Sent');
  expect(host.textContent).not.toContain('Not sent');
  expect(send()).toBeUndefined();
});

test('cards draw metrics, break lines at missing values and omit missing bars without a Send', async () => {
  const source = [
    'root = Stack([Card("Volume", [Stat("Count", 12345), Progress("Done", 1, 4), line, bars])])',
    'line = LineChart(["A","B","C"], [Series("Units", [1,null,3])])',
    'bars = BarChart(["A","B","C"], [Series("Units", [1,null,3])])',
  ].join('\n');
  await drawReply(source, async () => {});
  expect(host.textContent).toContain('12\u202f345');
  expect(host.textContent).toContain('25%');
  expect(host.querySelectorAll('.oc-box')).toHaveLength(2);
  expect(host.querySelectorAll('polyline')).toHaveLength(2);
  expect(host.querySelectorAll('.oc-track:not([role=progressbar]) .oc-bar-grow')).toHaveLength(2);
  expect(send()).toBeUndefined();
});

test('typed text survives a collapsed Details and a repeated Send submits it only once', async () => {
  const answers: ReplyAnswer[] = [];
  await drawReply('root = Stack([Details("More", [Input("reason", "Reason")])])', async (answer) => { answers.push(answer); });
  const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded]');
  const input = host.querySelector('input');
  if (!toggle || !input) throw new Error('Missing details editor');
  await act(() => toggle.click());
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '需要确认');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  const submit = send();
  if (!submit) throw new Error('Missing Send');
  expect(submit.disabled).toBe(false);
  await act(async () => { submit.click(); submit.click(); });
  expect(answers.map((answer) => answer.values)).toEqual([{ reason: '需要确认' }]);
  expect(send()).toBeUndefined();
});
