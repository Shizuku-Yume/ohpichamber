import React from 'react';
import { z } from 'zod';
import { MAX_OPEN_FILE_BYTES } from '@/lib/fileOpenLimits';
import { readAssetBlob, runtimeAssetsNeedFetch } from '@/lib/runtime-asset';
import { getRuntimeSwitchRevision, subscribeRuntimeEndpointChanged, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';


type HtmlPreviewRequest = { path: string; directory: string; revision: string; outsideWorkspace: boolean };

type HtmlPreviewUrlState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'inline'; srcDoc: string }
  | { status: 'error'; message: string };

type MintHtmlPreviewGrant = (request: HtmlPreviewRequest, signal: AbortSignal) => Promise<string>;

const previewGrantSchema = z.object({ grant: z.string().min(1) });

export const mintHtmlPreviewGrant = async (
  request: HtmlPreviewRequest,
  signal: AbortSignal,
  fetcher: typeof runtimeFetch = runtimeFetch,
): Promise<string> => {
  const response = await fetcher('/api/fs/preview', {
    method: 'POST',
    signal,
    query: {
      directory: request.directory || undefined,
      allowOutsideWorkspace: request.outsideWorkspace ? 'true' : undefined,
    },
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: request.path }),
  });
  if (!response.ok) {
    throw new Error(`Preview grant request failed (${response.status})`);
  }
  const parsed = previewGrantSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    throw new Error('Preview grant response was invalid');
  }
  return parsed.data.grant;
};

const previewRoute = (grant: string, pagePath: string): string => {
  const encoded = pagePath.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  const absolute = encoded.startsWith('/') ? encoded : `/${encoded}`;
  return `/api/fs/preview/${encodeURIComponent(grant)}${absolute}`;
};

export const htmlPreviewUrl = (grant: string, pagePath: string): string => (
  getRuntimeUrlResolver().api(previewRoute(grant, pagePath))
);

const passiveTags = new Set([
  'article', 'aside', 'blockquote', 'br', 'caption', 'code', 'dd', 'del', 'div', 'dl', 'dt',
  'em', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
  'hr', 'i', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre', 'section', 'small', 'span',
  'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul', 'b',
]);
const dropContents = new Set(['head', 'title', 'style', 'script', 'template', 'iframe', 'noscript', 'object', 'svg', 'math']);

const staticDocument = (source: string): string => {
  const inert = document.implementation.createHTMLDocument('');
  const template = inert.createElement('template');
  template.innerHTML = source;
  const output = inert.createElement('div');
  const copy = (node: Node, parent: HTMLElement) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(inert.createTextNode(node.textContent ?? ''));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.nodeName.toLowerCase();
    if (dropContents.has(tag)) return;
    const target = passiveTags.has(tag) ? inert.createElement(tag) : parent;
    if (target !== parent) parent.append(target);
    for (const child of node.childNodes) copy(child, target);
  };
  for (const node of template.content.childNodes) copy(node, output);
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'"><body>${output.innerHTML}</body>`;
};

export const readInlineHtmlPreview = async (
  grant: string, path: string, signal: AbortSignal, fetcher: typeof runtimeFetch = runtimeFetch,
): Promise<string> => {
  signal.throwIfAborted();
  if ([grant, ...path.split('/')].some((segment) => segment === '.' || segment === '..')) throw new Error('Invalid preview path');
  const response = await fetcher(previewRoute(grant, path), { signal, redirect: 'error' });
  if (!response.ok || response.redirected || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/html') {
    throw new Error('HTML preview unavailable');
  }
  const source = await (await readAssetBlob(response, MAX_OPEN_FILE_BYTES, signal)).text();
  signal.throwIfAborted();
  return staticDocument(source);
};

export const useHtmlPreviewUrl = (
  request: HtmlPreviewRequest | null,
  errorFallback: string,
  mint: MintHtmlPreviewGrant = mintHtmlPreviewGrant,
): HtmlPreviewUrlState => {
  const endpoint = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeSwitchRevision, getRuntimeSwitchRevision);
  const inline = runtimeAssetsNeedFetch();
  const path = request?.path ?? '';
  const directory = request?.directory ?? '';
  const revision = request?.revision ?? '';
  const outsideWorkspace = request?.outsideWorkspace ?? false;
  const key = JSON.stringify([endpoint, inline, path, directory, revision, outsideWorkspace]);
  const [held, setHeld] = React.useState<{ key: string; preview: HtmlPreviewUrlState } | null>(null);

  React.useEffect(() => {
    if (!path) {
      setHeld(null);
      return;
    }
    const controller = new AbortController();
    const unsubscribe = subscribeRuntimeEndpointWillChange(() => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    const current = () => !controller.signal.aborted && endpoint === getRuntimeSwitchRevision();
    const load = async () => {
      try {
        const grant = await mint({ path, directory, revision, outsideWorkspace }, signal);
        if (!current()) return;
        signal.throwIfAborted();
        const preview: HtmlPreviewUrlState = inline
          ? { status: 'inline', srcDoc: await readInlineHtmlPreview(grant, path, signal) }
          : { status: 'ready', url: htmlPreviewUrl(grant, path) };
        if (current()) setHeld({ key, preview });
      } catch {
        if (current()) setHeld({ key, preview: { status: 'error', message: errorFallback } });
      }
    };
    void load();
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [path, directory, revision, outsideWorkspace, errorFallback, mint, endpoint, inline, key]);

  if (!path) return { status: 'idle' };
  return held?.key === key ? held.preview : { status: 'loading' };
};
