import React from 'react';
import { flushSync } from 'react-dom';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { useI18n } from '@/lib/i18n';
import { debounce } from '@/lib/timing/debounce';
import { ArtifactMetaBar } from './ArtifactMetaBar';
import { formatArtifactSize } from './artifactMeta';
import { wheelZoomFactor } from './imageZoom';
import type { OpenedPdf, PdfDocument, PdfPage } from './pdfjs';

type OpenPdf = (url: string) => Promise<OpenedPdf>;

const openWithPdfJs: OpenPdf = async (url) => (await import('./pdfjs')).openPdf(url);

// external: #5823 Android WebView and Chrome report no built-in PDF viewer and leave PDF frames empty.
const hasBuiltInPdfViewer = (): boolean => navigator.pdfViewerEnabled !== false;

const PAGE_GAP_PX = 8;

const UNREADABLE_PDF_ERRORS = new Set(['InvalidPDFException', 'PasswordException']);

type PageSize = { width: number; height: number };

const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];
const pageHeight = (size: PageSize, width: number) => Math.round(size.height * width / size.width);

function renderScale(size: PageSize, width: number) {
  return Math.min(
    width / size.width * (window.devicePixelRatio || 1),
    8192 / Math.max(size.width, size.height),
    Math.sqrt(8_000_000 / (size.width * size.height)),
  );
}

function projectY(sizes: PageSize[], width: number, nextWidth: number, y: number) {
  let top = PAGE_GAP_PX;
  for (const size of sizes) {
    const height = pageHeight(size, width);
    const nextHeight = pageHeight(size, nextWidth);
    if (y <= PAGE_GAP_PX + height && height > 0) return top + (y - PAGE_GAP_PX) / height * nextHeight;
    if (y <= PAGE_GAP_PX * 2 + height) return top + nextHeight + y - PAGE_GAP_PX - height;
    y -= height + PAGE_GAP_PX;
    top += nextHeight + PAGE_GAP_PX;
  }
  return top;
}

const distance = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

function usePdfZoom(scroller: HTMLElement | null, sizes: PageSize[] | null) {
  const [{ fit, zoom }, setView] = React.useState({ fit: 0, zoom: 1 });
  const actual = (sizes?.[0]?.width ?? 0) * 96 / 72;
  const width = Math.round(fit * zoom);
  const ceiling = fit ? Math.max(6, actual / fit) : 6;
  const pending = React.useRef<{ left: number; top: number } | null>(null);

  const update = React.useCallback((scale: number, x: number, y: number, nextFit = fit) => {
    if (!scroller || !sizes || nextFit <= 0) return;
    const nextZoom = Math.min(Math.max(6, actual / nextFit), Math.max(1, scale));
    const nextWidth = Math.round(nextFit * nextZoom);
    if (width && nextWidth !== width) {
      pending.current = {
        left: (scroller.scrollLeft + x - PAGE_GAP_PX) * nextWidth / width + PAGE_GAP_PX - x - (nextFit - fit) / 2,
        top: projectY(sizes, width, nextWidth, scroller.scrollTop + y) - y,
      };
    }
    if (nextFit !== fit || nextZoom !== zoom) setView({ fit: nextFit, zoom: nextZoom });
  }, [scroller, sizes, fit, actual, width, zoom]);

  const center = (next: number) => {
    if (scroller) update(next, scroller.clientWidth / 2, scroller.clientHeight / 2);
  };
  const view = React.useRef({ fit, zoom, update });
  React.useLayoutEffect(() => {
    view.current = { fit, zoom, update };
    if (!scroller || !pending.current) return;
    scroller.scrollLeft = pending.current.left;
    scroller.scrollTop = pending.current.top;
    pending.current = null;
  }, [scroller, fit, zoom, update]);

  React.useLayoutEffect(() => {
    if (!scroller) return;
    const measure = () => {
      const current = view.current;
      current.update(current.zoom, current.fit / 2 + PAGE_GAP_PX, scroller.clientHeight / 2, scroller.clientWidth - 2 * PAGE_GAP_PX);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    const zoomAt = (next: number, clientX: number, clientY: number) => {
      const rect = scroller.getBoundingClientRect();
      flushSync(() => view.current.update(next, clientX - rect.left, clientY - rect.top));
    };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomAt(view.current.zoom * wheelZoomFactor(event.deltaY, event.deltaMode), event.clientX, event.clientY);
    };
    let pinch: { zoom: number; span: number } | null = null;
    const start = (event: TouchEvent) => {
      const touches = event.touches;
      pinch = touches.length === 2 ? { zoom: view.current.zoom, span: distance(touches[0], touches[1]) } : null;
    };
    const move = (event: TouchEvent) => {
      if (!pinch?.span || event.touches.length !== 2) return;
      event.preventDefault();
      const a = event.touches[0];
      const b = event.touches[1];
      zoomAt(pinch.zoom * distance(a, b) / pinch.span, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    };
    scroller.addEventListener('wheel', wheel, { passive: false });
    scroller.addEventListener('touchstart', start, { passive: true });
    scroller.addEventListener('touchmove', move, { passive: false });
    scroller.addEventListener('touchend', start);
    scroller.addEventListener('touchcancel', start);
    return () => {
      observer.disconnect();
      scroller.removeEventListener('wheel', wheel);
      scroller.removeEventListener('touchstart', start);
      scroller.removeEventListener('touchmove', move);
      scroller.removeEventListener('touchend', start);
      scroller.removeEventListener('touchcancel', start);
    };
  }, [scroller]);

  return { width, zoom, fit, actual, ceiling, center };
}

const PdfPageCanvas: React.FC<{
  doc: PdfDocument;
  pageNumber: number;
  size: PageSize;
  width: number;
  scroller: HTMLElement | null;
  label: string;
}> = ({ doc, pageNumber, size, width, scroller, label }) => {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [near, setNear] = React.useState(false);

  const observePage = React.useCallback((box: HTMLDivElement | null) => {
    if (!box || !scroller) return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.some((entry) => entry.isIntersecting)),
      { root: scroller, rootMargin: '100% 0px' },
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, [scroller]);

  const attachCanvas = React.useCallback((canvas: HTMLCanvasElement | null) => {
    canvasRef.current = canvas;
    if (!canvas) return;
    return () => {
      canvas.width = canvas.height = 0;
      canvasRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!near || width <= 0) {
      canvas.width = canvas.height = 0;
      return;
    }
    let cancelled = false;
    let task: ReturnType<PdfPage['render']> | null = null;
    const paint = async () => {
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale: renderScale(size, width) });
      const buffer = document.createElement('canvas');
      buffer.width = Math.max(1, Math.floor(viewport.width));
      buffer.height = Math.max(1, Math.floor(viewport.height));
      try {
        task = page.render({ canvas: buffer, viewport });
        await task.promise;
        if (cancelled) return;
        canvas.width = buffer.width;
        canvas.height = buffer.height;
        canvas.getContext('2d')?.drawImage(buffer, 0, 0);
      } finally {
        task = null;
        buffer.width = buffer.height = 0;
      }
    };
    const renderSettledPage = debounce(() => void paint().catch(() => {}), canvas.width ? 100 : 0);
    renderSettledPage();
    return () => {
      cancelled = true;
      renderSettledPage.cancel();
      task?.cancel();
    };
  }, [doc, pageNumber, near, width, size]);

  return (
    <div
      ref={observePage}
      data-pdf-page={pageNumber}
      className="shrink-0 bg-white"
      style={{ width, height: pageHeight(size, width) }}
    >
      <canvas ref={attachCanvas} role="img" aria-label={label} className="block h-full w-full" />
    </div>
  );
};

const PdfPages: React.FC<{
  src: string;
  name: string;
  sizeBytes: number | null;
  download?: React.ReactNode;
  openPdf: OpenPdf;
}> = ({ src, name, sizeBytes, download, openPdf }) => {
  const { t } = useI18n();
  const [state, setState] = React.useState<
    | { status: 'loading' }
    | { status: 'failed'; unreadable: boolean }
    | { status: 'ready'; doc: PdfDocument; sizes: PageSize[] }
  >({ status: 'loading' });
  const [scroller, setScroller] = React.useState<HTMLElement | null>(null);
  const { width, zoom, fit, actual, ceiling, center } = usePdfZoom(scroller, state.status === 'ready' ? state.sizes : null);

  React.useEffect(() => {
    if (!src) return;
    let cancelled = false;
    let opened: OpenedPdf | null = null;
    setState({ status: 'loading' });
    void (async () => {
      try {
        opened = await openPdf(src);
        if (cancelled) {
          void opened.destroy();
          return;
        }
        const doc = await opened.promise;
        const pageNumbers = Array.from({ length: doc.numPages }, (_, index) => index + 1);
        const sizes = await Promise.all(pageNumbers.map(async (number): Promise<PageSize> => {
          const viewport = (await doc.getPage(number)).getViewport({ scale: 1 });
          return { width: viewport.width, height: viewport.height };
        }));
        if (!cancelled) setState({ status: 'ready', doc, sizes });
      } catch (error) {
        if (!cancelled) setState({ status: 'failed', unreadable: error instanceof Error && UNREADABLE_PDF_ERRORS.has(error.name) });
      }
    })();
    return () => {
      cancelled = true;
      void opened?.destroy();
    };
  }, [src, openPdf]);

  const pageCount = state.status === 'ready' ? state.sizes.length : null;
  const pages = pageCount === null
    ? ''
    : t(pageCount === 1 ? 'filesView.artifact.pdf.pagesSingle' : 'filesView.artifact.pdf.pagesPlural', { pages: pageCount });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ArtifactMetaBar
        items={[pages, formatArtifactSize(sizeBytes)]}
        actions={state.status === 'ready' ? (
          <>
            <Button
              type="button" variant="ghost" size="xs" aria-label={t('filesView.artifact.image.zoomOut')}
              disabled={!fit || zoom <= 1} onClick={() => center([...ZOOM_STEPS].reverse().find((step) => step < zoom) ?? 1)}
            >
              <Icon name="subtract" className="size-4" />
            </Button>
            <Button
              type="button" variant="ghost" size="xs" className="min-w-11 tabular-nums" aria-label="100%"
              disabled={!fit || actual <= fit} onClick={() => center(actual / fit)}
            >
              {fit && actual ? Math.round(width / actual * 100) + '%' : '—'}
            </Button>
            <Button
              type="button" variant="ghost" size="xs" aria-label={t('filesView.artifact.image.zoomIn')}
              disabled={!fit || zoom >= ceiling} onClick={() => center(ZOOM_STEPS.find((step) => step > zoom) ?? ceiling)}
            >
              <Icon name="add" className="size-4" />
            </Button>
            <Button type="button" variant="chip" size="xs" aria-pressed={zoom === 1} onClick={() => center(1)}>
              {t('filesView.artifact.image.fit')}
            </Button>
          </>
        ) : null}
      />
      {state.status === 'failed' ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="max-w-md text-muted-foreground">{t(state.unreadable ? 'filesView.artifact.pdf.loadFailed' : 'filesView.error.readFileFailed')}</div>
          {download}
        </div>
      ) : state.status === 'loading' ? (
        <div className="flex items-center gap-2 p-3 text-muted-foreground">
          <Icon name="loader-4" className="size-4 animate-spin" />
          {t('common.loading')}
        </div>
      ) : (
        <ScrollableOverlay
          ref={setScroller}
          outerClassName="min-h-0 flex-1 bg-[var(--surface-background)]"
          style={{ padding: PAGE_GAP_PX, overflowAnchor: 'none', touchAction: 'pan-x pan-y' }}
          dir="ltr"
        >
          <div className="flex flex-col items-center" style={{ gap: PAGE_GAP_PX, width }}>
            {width > 0 && state.sizes.map((size, index) => (
              <PdfPageCanvas
                key={index}
                doc={state.doc}
                pageNumber={index + 1}
                size={size}
                width={width}
                scroller={scroller}
                label={t('filesView.artifact.pdf.pageLabel', { page: index + 1, name })}
              />
            ))}
          </div>
        </ScrollableOverlay>
      )}
    </div>
  );
};

export const PdfArtifact: React.FC<{
  src: string;
  name: string;
  sizeBytes: number | null;
  download?: React.ReactNode;
  openPdf?: OpenPdf;
}> = ({ src, name, sizeBytes, download, openPdf = openWithPdfJs }) => {
  if (hasBuiltInPdfViewer()) {
    return (
      <div className="h-full overflow-hidden bg-[var(--surface-background)]">
        <iframe src={src} className="h-full w-full border-0" title={name} />
      </div>
    );
  }
  return <PdfPages key={src} src={src} name={name} sizeBytes={sizeBytes} download={download} openPdf={openPdf} />;
};
