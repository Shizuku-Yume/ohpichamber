import { afterAll, afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { Window } from 'happy-dom';
import { codeToTokens } from '@pierre/highlights';

import { getCodeTokenTheme } from '@/lib/shiki/appThemeRegistry';
import { themes } from '@/lib/theme/themes';
import { loadHighlights } from '@/components/chat/markdown/highlightsEngine';

const dom = new Window();
Object.assign(globalThis, {
  window: dom,
  document: dom.document,
  MutationObserver: dom.MutationObserver,
  Node: dom.Node,
  HTMLElement: dom.HTMLElement,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
});

const { EditorView } = await import('@codemirror/view');
const { codeHighlightExtension } = await import('./codeHighlight');

const theme = getCodeTokenTheme(themes[0]).zed;
const views: InstanceType<typeof EditorView>[] = [];
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  document.body.replaceChildren();
  jest.useRealTimers();
});
afterAll(() => dom.happyDOM.close());

/** The color each character is painted with, per line. */
const paintedColors = (view: InstanceType<typeof EditorView>): string[][] =>
  Array.from(view.contentDOM.querySelectorAll('.cm-line'), (line) => {
    const colors: string[] = [];
    const walk = (node: Node, color: string) => {
      if (node.nodeType === 3) {
        for (let i = 0; i < (node.textContent ?? '').length; i += 1) colors.push(color);
        return;
      }
      const style = node instanceof HTMLElement ? node.getAttribute('style') ?? '' : '';
      const own = /color:\s*([^;]+)/.exec(style)?.[1] ?? color;
      node.childNodes.forEach((child) => walk(child, own));
    };
    walk(line, '');
    return colors;
  });

/** What one full pass over the document would paint. */
const expectedColors = (code: string): string[][] =>
  codeToTokens(code, { lang: 'typescript', theme }).tokens.map((line) =>
    line.flatMap((token) => Array.from({ length: token.content.length }, () => token.color ?? '')));

test('incremental colors match a full pass after typing and multi-range edits', async () => {
  const view = new EditorView({
    doc: 'const a = 1;\nlet b = "x";\n',
    extensions: [codeHighlightExtension({ language: 'typescript', theme })],
    parent: document.body,
  });
  views.push(view);
  await loadHighlights();
  jest.advanceTimersByTime(20);
  expect(paintedColors(view)).toEqual(expectedColors(view.state.doc.toString()));
  expect(paintedColors(view)[0].some(Boolean)).toBe(true);

  // An unterminated comment recolors every line below it.
  view.dispatch({ changes: { from: 0, insert: '/* ' } });
  expect(paintedColors(view)).toEqual(expectedColors(view.state.doc.toString()));

  view.dispatch({ changes: [{ from: 0, to: 3 }, { from: view.state.doc.length, insert: '// end\nconst c = `t`;' }] });
  expect(paintedColors(view)).toEqual(expectedColors(view.state.doc.toString()));
});

test('compact JSON is kept plain and reformatting the same data restores syntax colors', async () => {
  const rows = Array.from({ length: 8 }, () => Array.from({ length: 80 }, (_, index) => index));
  const compact = JSON.stringify(rows);
  const wrapped = compact.replaceAll('],[', '],\n[');
  const view = new EditorView({
    doc: compact,
    extensions: [codeHighlightExtension({ language: 'json', theme })],
    parent: document.body,
  });
  views.push(view);
  await loadHighlights();
  jest.advanceTimersByTime(20);

  expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe(compact);
  expect(view.contentDOM.querySelectorAll('.cm-line span').length).toBeLessThanOrEqual(1);
  view.dispatch({ changes: { from: 0, to: compact.length, insert: wrapped } });
  expect(view.state.doc.toString()).toBe(wrapped);
  expect(new Set(paintedColors(view)[0]).size).toBeGreaterThan(1);
});
